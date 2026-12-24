import type { Request, Response } from 'express';
import {
  BillsService,
  type BillInput,
  type CostInput,
  type PaymentInput,
  type ShipmentInput,
} from './bills.service.js';
import type { TenantScope } from '../../types/tenant.js';
import { ValidationError } from '../../utils/errors.js';
import { WhatsAppFoundationService } from '../whatsapp/whatsapp.service.js';
import { wsEvents } from '../../ws/gateway.js';
import { applyPaginationHeaders, parseOptionalPagination } from '../../utils/pagination.js';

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
    const billType = (req.body as { bill_type?: string }).bill_type ?? 'kacha';
    const bill = await BillsService.createBill(scope, billType, req.body as BillInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    res.status(201).json(bill);
  }

  static async createKacha(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const bill = await BillsService.createBill(scope, 'kacha', req.body as BillInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    res.status(201).json(bill);
  }

  static async createPakka(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const bill = await BillsService.createBill(scope, 'pakka', req.body as BillInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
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
    res.status(200).json(bill);
  }

  static async deleteBill(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    await BillsService.deleteBill(scope, id);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    res.status(204).send();
  }

  static async convertToPakka(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.convertToPakka(scope, id, req.body as { gst_number?: string; gst_percentage?: number | string; products?: BillInput['products'] });
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    res.status(200).json(bill);
  }

  static async recordPayment(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.recordPayment(scope, id, req.body as PaymentInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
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
    res.status(200).json(bill);
  }

  static async reopenProfit(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.reopenProfit(scope, id);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    res.status(200).json(bill);
  }

  static async addTransportationCost(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.addTransportationCost(scope, id, req.body as CostInput);
    res.status(201).json(bill);
  }

  static async addMiscCost(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.addMiscCost(scope, id, req.body as CostInput);
    res.status(201).json(bill);
  }

  static async createShipment(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const bill = await BillsService.createShipment(scope, id, req.body as ShipmentInput);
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
