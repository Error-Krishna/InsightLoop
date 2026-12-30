import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { calculateBillTotals } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { ValidationError } from '../../utils/errors.js';
import { applyPaginationHeaders, parseOptionalPagination } from '../../utils/pagination.js';
import { wsEvents } from '../../ws/gateway.js';
import { ApprovalRulesService } from '../approvals/approvalRules.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { WhatsAppFoundationService } from '../whatsapp/whatsapp.service.js';
import {
  BillsService,
  type BillInput,
  type CostInput,
  type PaymentInput,
  type ShipmentInput,
} from './bills.service.js';

function estimateBillGrandTotal(input: BillInput, billType: string): number {
  const products = (input.products ?? []).map((p) => ({
    quantity: Number(p.quantity) || 0,
    rate: Number(p.rate) || 0,
  }));
  if (products.length === 0) return 0;
  const totals = calculateBillTotals(
    products,
    Number(input.discount) || 0,
    billType === 'pakka' ? Number(input.gst_percentage) || 0 : 0
  );
  return totals.grand_total;
}

async function maybeQueueBillApproval(
  req: Request,
  scope: TenantScope,
  billType: string,
  input: BillInput
): Promise<{ id: string } | null> {
  const estimatedTotal = estimateBillGrandTotal(input, billType);
  const check = await ApprovalRulesService.requiresApprovalForAction(
    scope,
    'LARGE_INVOICE',
    estimatedTotal,
    req.auth
  );
  if (!check.required) return null;

  const buyerName = input.buyer?.name ?? input.buyer_name ?? 'Customer';
  const buyerPhone = input.buyer?.phone ?? input.buyer_phone ?? '';
  const buyerAddress = input.buyer?.address ?? input.buyer_address ?? '';
  const proposal = await ApprovalsService.createProposal(scope, {
    sourceType: 'business_note',
    sourceId: `direct:bill:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`,
    sourceChannel: 'website',
    actorLabel: req.auth?.email ?? req.user?.email ?? 'staff',
    originalText: `Create ${billType} bill for ${buyerName} (total ₹${estimatedTotal})`,
    intent: 'BILL_MANAGEMENT',
    confidence: 1,
    rationale: `Invoice total ₹${estimatedTotal} meets approval rule threshold (${check.rule?.label ?? 'LARGE_INVOICE'}).`,
    operations: [
      {
        action_id: crypto.randomUUID(),
        action_code: 'CREATE_ORDER_DRAFT',
        classification: 'OPERATIONAL_CRUD',
        bill_type: billType === 'pakka' ? 'pakka' : 'kacha',
        buyer_name: buyerName,
        buyer_phone: buyerPhone,
        buyer_address: buyerAddress,
        gst_number: input.gst_number ?? input.buyer?.gst_number ?? null,
        gst_percentage: Number(input.gst_percentage) || 0,
        products: (input.products ?? []).map((p) => ({
          name: p.name,
          quantity: Number(p.quantity) || 0,
          unit: p.unit ?? 'pcs',
          rate: Number(p.rate) || 0,
          inventory_item_id: p.inventory_item_id ?? null,
        })),
      },
    ],
  });

  await AuditService.recordFromRequest(req, {
    action: 'APPROVAL_QUEUED',
    module: billType === 'pakka' ? 'invoices' : 'bills',
    entityType: 'bill',
    newValues: { proposal_id: proposal.id, estimated_total: estimatedTotal, bill_type: billType },
  });

  return { id: String(proposal.id) };
}

export class BillsController {
  // Collections & filters
  static async listBills(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const billType = req.query.type as string | undefined;
    const list = await BillsService.listBills(scope, billType);
    res.status(200).json(applyPaginationHeaders(res, list, parseOptionalPagination(req)));
  }

  static async createBill(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as BillInput;
    const billType = input.bill_type ?? 'kacha';
    const queued = await maybeQueueBillApproval(req, scope, billType, input);
    if (queued) {
      res.status(202).json({
        status: 'PENDING_APPROVAL',
        proposal_id: queued.id,
        detail: 'Invoice exceeds threshold and has been queued for approval.',
      });
      return;
    }
    const bill = await BillsService.createBill(scope, billType, input);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CREATE',
      module: billType === 'pakka' ? 'invoices' : 'bills',
      entityType: 'bill',
      entityId: String(bill.id ?? ''),
      newValues: { invoice_number: bill.invoice_number, grand_total: bill.grand_total, bill_type: bill.bill_type },
    });
    res.status(201).json(bill);
  }

  static async createKacha(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as BillInput;
    const queued = await maybeQueueBillApproval(req, scope, 'kacha', input);
    if (queued) {
      res.status(202).json({
        status: 'PENDING_APPROVAL',
        proposal_id: queued.id,
        detail: 'Bill exceeds threshold and has been queued for approval.',
      });
      return;
    }
    const bill = await BillsService.createBill(scope, 'kacha', input);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CREATE',
      module: 'bills',
      entityType: 'bill',
      entityId: String(bill.id ?? ''),
      newValues: { invoice_number: bill.invoice_number, grand_total: bill.grand_total, bill_type: 'kacha' },
    });
    res.status(201).json(bill);
  }

  static async createPakka(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as BillInput;
    const queued = await maybeQueueBillApproval(req, scope, 'pakka', input);
    if (queued) {
      res.status(202).json({
        status: 'PENDING_APPROVAL',
        proposal_id: queued.id,
        detail: 'Invoice exceeds threshold and has been queued for approval.',
      });
      return;
    }
    const bill = await BillsService.createBill(scope, 'pakka', input);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CREATE',
      module: 'invoices',
      entityType: 'bill',
      entityId: String(bill.id ?? ''),
      newValues: { invoice_number: bill.invoice_number, grand_total: bill.grand_total, bill_type: 'pakka' },
    });
    res.status(201).json(bill);
  }

  // Specific Bill Actions
  static async getBill(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.getBill(scope, id);
    res.status(200).json(bill);
  }

  static async updateBill(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.updateBill(scope, id, req.body as BillInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'UPDATE',
      module: bill.bill_type === 'pakka' ? 'invoices' : 'bills',
      entityType: 'bill',
      entityId: id,
      newValues: req.body,
    });
    res.status(200).json(bill);
  }

  static async deleteBill(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    await BillsService.deleteBill(scope, id);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'DELETE',
      module: 'bills',
      entityType: 'bill',
      entityId: id,
    });
    res.status(204).send();
  }

  static async convertToPakka(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.convertToPakka(
      scope,
      id,
      req.body as { gst_number?: string; gst_percentage?: number | string; products?: BillInput['products'] }
    );
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CONVERT_PAKKA',
      module: 'invoices',
      entityType: 'bill',
      entityId: id,
      newValues: { invoice_number: bill.invoice_number, grand_total: bill.grand_total },
    });
    res.status(200).json(bill);
  }

  static async recordPayment(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.recordPayment(scope, id, req.body as PaymentInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'RECORD_PAYMENT',
      module: 'payments',
      entityType: 'bill',
      entityId: id,
      newValues: req.body,
    });
    res.status(201).json(bill);
  }

  static async getProfitPreview(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const preview = await BillsService.getProfitPreview(scope, id);
    res.status(200).json(preview);
  }

  static async confirmProfit(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const body = req.body as { confirmed_amount?: number | string | null } | undefined;
    let override: number | undefined;
    if (body?.confirmed_amount !== undefined && body.confirmed_amount !== null && body.confirmed_amount !== '') {
      const parsed = Number(body.confirmed_amount);
      if (!Number.isFinite(parsed)) {
        throw new ValidationError('confirmed_amount must be a valid number.');
      }
      override = parsed;
    }
    const bill = await BillsService.confirmProfit(scope, id, override);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CONFIRM_PROFIT',
      module: 'bills',
      entityType: 'bill',
      entityId: id,
      newValues: { confirmed_amount: bill.profit_confirmed_amount },
    });
    res.status(200).json(bill);
  }

  static async reopenProfit(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.reopenProfit(scope, id);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'REOPEN_PROFIT',
      module: 'bills',
      entityType: 'bill',
      entityId: id,
    });
    res.status(200).json(bill);
  }

  static async addTransportationCost(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.addTransportationCost(scope, id, req.body as CostInput);
    await AuditService.recordFromRequest(req, {
      action: 'ADD_TRANSPORT_COST',
      module: 'bills',
      entityType: 'bill',
      entityId: id,
      newValues: req.body,
    });
    res.status(201).json(bill);
  }

  static async addMiscCost(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.addMiscCost(scope, id, req.body as CostInput);
    await AuditService.recordFromRequest(req, {
      action: 'ADD_MISC_COST',
      module: 'bills',
      entityType: 'bill',
      entityId: id,
      newValues: req.body,
    });
    res.status(201).json(bill);
  }

  static async createShipment(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.createShipment(scope, id, req.body as ShipmentInput);
    await AuditService.recordFromRequest(req, {
      action: 'CREATE_SHIPMENT',
      module: 'orders',
      entityType: 'bill',
      entityId: id,
      newValues: req.body,
    });
    res.status(201).json(bill);
  }

  static async getBillAssignments(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const assignments = await BillsService.getBillAssignments(scope, id);
    res.status(200).json(assignments);
  }

  static async getBillPdf(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const { pdf, filename } = await BillsService.getBillPdf(scope, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.status(200).send(pdf);
  }

  static async shareWhatsApp(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const body = req.body as
      | { phone?: string; phoneNumber?: string; contactId?: string; template?: string; languageCode?: string }
      | undefined;
    const result = await BillsService.shareWhatsApp(scope, id, {
      phone: typeof body?.phone === 'string' ? body.phone : undefined,
      phoneNumber: typeof body?.phoneNumber === 'string' ? body.phoneNumber : undefined,
      contactId: typeof body?.contactId === 'string' ? body.contactId : undefined,
      template: typeof body?.template === 'string' ? body.template : undefined,
      languageCode: typeof body?.languageCode === 'string' ? body.languageCode : undefined,
    });
    res.status(200).json(result);
  }

  static async getBillWhatsAppHistory(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const history = await BillsService.getBillWhatsAppMessages(scope, id);
    res.status(200).json(history);
  }
}
