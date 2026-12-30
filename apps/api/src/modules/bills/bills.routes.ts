import { Router } from 'express';
import { BillsController } from './bills.controller.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const billsRouter = Router();

billsRouter.use(requireAuth);

// 1. Collections & Filters
billsRouter.get(
  '/',
  requirePermission(['bills.view', 'invoices.view', 'orders.view'], 'any'),
  asyncHandler(BillsController.listBills)
);
billsRouter.post(
  '/',
  requirePermission(['bills.create', 'orders.create'], 'any'),
  asyncHandler(BillsController.createBill)
);
billsRouter.post(
  '/kacha',
  requirePermission(['bills.create', 'orders.create'], 'any'),
  asyncHandler(BillsController.createKacha)
);
billsRouter.all('/kacha', (req, res) => {
  res.status(405).json({ detail: `Method "${req.method}" not allowed.` });
});
billsRouter.post(
  '/pakka',
  requirePermission(['invoices.create', 'orders.create'], 'any'),
  asyncHandler(BillsController.createPakka)
);
billsRouter.all('/pakka', (req, res) => {
  res.status(405).json({ detail: `Method "${req.method}" not allowed.` });
});

// 2. Specific Bill Actions
billsRouter.get(
  '/:id',
  requirePermission(['bills.view', 'invoices.view', 'orders.view'], 'any'),
  asyncHandler(BillsController.getBill)
);
billsRouter.put(
  '/:id',
  requirePermission(['bills.edit', 'invoices.edit', 'orders.edit'], 'any'),
  asyncHandler(BillsController.updateBill)
);
billsRouter.delete(
  '/:id',
  requirePermission(['bills.delete', 'invoices.delete', 'orders.delete'], 'any'),
  asyncHandler(BillsController.deleteBill)
);
billsRouter.post(
  '/:id/convert',
  requirePermission(['invoices.create', 'bills.edit'], 'any'),
  asyncHandler(BillsController.convertToPakka)
);
billsRouter.post(
  '/:id/record-payment',
  requirePermission('payments.create'),
  asyncHandler(BillsController.recordPayment)
);
billsRouter.get(
  '/:id/profit-preview',
  requirePermission(['bills.view', 'invoices.view', 'reports.view'], 'any'),
  asyncHandler(BillsController.getProfitPreview)
);
billsRouter.post(
  '/:id/confirm-profit',
  requirePermission(['bills.approve', 'invoices.approve', 'financial_ledger.approve'], 'any'),
  asyncHandler(BillsController.confirmProfit)
);
billsRouter.post(
  '/:id/reopen-profit',
  requirePermission(['bills.approve', 'invoices.approve', 'financial_ledger.approve'], 'any'),
  asyncHandler(BillsController.reopenProfit)
);
billsRouter.post(
  '/:id/transportation-cost',
  requirePermission(['bills.edit', 'payments.create'], 'any'),
  asyncHandler(BillsController.addTransportationCost)
);
billsRouter.post(
  '/:id/misc-cost',
  requirePermission(['bills.edit', 'payments.create'], 'any'),
  asyncHandler(BillsController.addMiscCost)
);
billsRouter.post(
  '/:id/shipments',
  requirePermission(['orders.edit', 'production.edit'], 'any'),
  asyncHandler(BillsController.createShipment)
);
billsRouter.get(
  '/:id/assignments',
  requirePermission(['bills.view', 'orders.view', 'production.view'], 'any'),
  asyncHandler(BillsController.getBillAssignments)
);
billsRouter.get(
  '/:id/pdf',
  requirePermission(['bills.export', 'invoices.export'], 'any'),
  asyncHandler(BillsController.getBillPdf)
);
billsRouter.post(
  '/:id/share-whatsapp',
  requirePermission(['whatsapp.create', 'bills.export', 'invoices.export'], 'any'),
  asyncHandler(BillsController.shareWhatsApp)
);
billsRouter.post(
  '/:id/whatsapp',
  requirePermission(['whatsapp.create', 'bills.export', 'invoices.export'], 'any'),
  asyncHandler(BillsController.shareWhatsApp)
);
billsRouter.get(
  '/:id/whatsapp',
  requirePermission(['whatsapp.view', 'bills.view', 'invoices.view'], 'any'),
  asyncHandler(BillsController.getBillWhatsAppHistory)
);
