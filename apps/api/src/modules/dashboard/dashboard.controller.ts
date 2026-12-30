import type { Request, Response } from 'express';
import { hasEffectivePermission } from '@insightloop/shared';
import type { EffectiveAuthContext } from '../../types/express.js';
import type { TenantScope } from '../../types/tenant.js';
import { DashboardService } from './dashboard.service.js';

export function canViewDashboardFinancials(auth?: EffectiveAuthContext): boolean {
  if (!auth) return true;
  if (auth.isOwner) return true;
  return hasEffectivePermission(
    auth.permissions,
    ['reports.view', 'financial_ledger.view', 'bills.view', 'invoices.view', 'payroll.view'],
    'any'
  );
}

export function sanitizeDashboardOverview(
  data: Record<string, unknown>,
  auth?: EffectiveAuthContext
): Record<string, unknown> {
  if (canViewDashboardFinancials(auth)) return data;
  return {
    ...data,
    financial_restricted: true,
    total_revenue: null,
    total_profit: null,
    total_expenses: null,
    monthly_revenue: null,
    monthly_profit: null,
    profit_margin: null,
    revenue_change: null,
    profit_change: null,
    expense_change: null,
    rev_exp: [],
    profit_trends: [],
    worker_payments: [],
    summary:
      data.summary && typeof data.summary === 'object'
        ? {
            ...(data.summary as Record<string, unknown>),
            total_revenue: null,
            total_profit: null,
            total_expenses: null,
            monthly_revenue: null,
            monthly_profit: null,
            profit_margin: null,
            pending_receivables: null,
            worker_payables: null,
          }
        : data.summary,
  };
}

export class DashboardController {
  static async getOverview(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const data = await DashboardService.getDashboardData(scope);
    res.status(200).json(sanitizeDashboardOverview(data, req.auth));
  }

  static async getSummary(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const summary = await DashboardService.getSummaryData(scope);
    if (canViewDashboardFinancials(req.auth)) {
      res.status(200).json(summary);
      return;
    }
    res.status(200).json({
      ...(summary as Record<string, unknown>),
      financial_restricted: true,
      total_revenue: null,
      total_profit: null,
      total_expenses: null,
      monthly_revenue: null,
      monthly_profit: null,
      profit_margin: null,
    });
  }

  static async getRevExp(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const months = req.query.months ? parseInt(req.query.months as string, 10) : 6;
    const data = await DashboardService.getRevExpData(scope, months);
    res.status(200).json(data);
  }

  static async getProfitTrends(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const months = req.query.months ? parseInt(req.query.months as string, 10) : 6;
    const interval = (req.query.interval as string) || 'monthly';
    const data = await DashboardService.getProfitTrends(scope, months, interval);
    res.status(200).json(data);
  }

  static async getWorkers(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const workers = await DashboardService.getWorkerPayments(scope);
    if (canViewDashboardFinancials(req.auth)) {
      res.status(200).json({ workers });
      return;
    }
    res.status(200).json({
      workers: (workers as Record<string, unknown>[]).map((w) => ({
        ...w,
        total_earned: null,
        total_paid: null,
        balance_due: null,
      })),
      financial_restricted: true,
    });
  }

  static async getTopWorkers(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const workers = await DashboardService.getTopWorkers(scope);
    res.status(200).json({ workers });
  }

  static async exportReport(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const type = String(req.params.type ?? '');
    const fileUrl = await DashboardService.generateExportFile(scope, type);
    res.status(200).json({ file_url: fileUrl });
  }
}
