import { type ObjectId } from 'mongodb';
import { AiRepository } from './ai.repository.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import type { TenantScope } from '../../types/tenant.js';
import { logger } from '../../utils/logger.js';
import { formatDjangoIso } from '../../utils/timezone.js';

export class AiService {
  static getConfig() {
    return {
      websocket_path: '/ws/ai-assistant/',
      starter_prompts: [
        'Export business trends',
        'Show me revenue trends',
        'Show worker productivity',
      ],
    };
  }

  static async getInsightData(scope: TenantScope, insightType: string) {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);

    if (insightType === 'revenue_trends') {
      const bizPipeline = [
        {
          $match: {
            date: { $gte: startDate, $lte: endDate },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
            total_revenue: { $sum: { $multiply: ['$quantity', '$selling_price'] } },
          },
        },
        { $sort: { _id: 1 as const } },
      ];

      const billPipeline = [
        {
          $match: {
            profit_confirmed: true,
            $or: [
              { profit_confirmed_at: { $gte: startDate, $lte: endDate } },
              { profit_confirmed_at: { $exists: false }, created_at: { $gte: startDate, $lte: endDate } },
            ],
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: { $ifNull: ['$profit_confirmed_at', '$created_at'] },
              },
            },
            total_revenue: {
              $sum: {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ['$payments', []] } }, 0] },
                  {
                    $reduce: {
                      input: { $ifNull: ['$payments', []] },
                      initialValue: 0,
                      in: { $add: ['$$value', { $ifNull: ['$$this.amount', 0] }] },
                    },
                  },
                  { $ifNull: ['$grand_total', 0] },
                ],
              },
            },
          },
        },
        { $sort: { _id: 1 as const } },
      ];

      const [bizResults, billResults] = await Promise.all([
        AiRepository.aggregateBusinessData<{ _id: string; total_revenue: number }>(scope, bizPipeline),
        AiRepository.aggregateBills<{ _id: string; total_revenue: number }>(scope, billPipeline),
      ]);

      const merged = new Map<string, number>();
      for (const r of [...bizResults, ...billResults]) {
        if (!r._id) continue;
        merged.set(r._id, (merged.get(r._id) ?? 0) + (Number(r.total_revenue) || 0));
      }

      return Array.from(merged.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, revenue]) => ({
          date,
          revenue: Math.round(revenue * 100) / 100,
        }));
    }

    if (insightType === 'profit_analysis') {
      const bizPipeline = [
        {
          $match: {
            date: { $gte: startDate, $lte: endDate },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
            total_profit: {
              $sum: {
                $subtract: [
                  { $multiply: ['$quantity', '$selling_price'] },
                  { $multiply: ['$quantity', '$production_cost'] },
                ],
              },
            },
          },
        },
        { $sort: { _id: 1 as const } },
      ];

      const billPipeline = [
        {
          $match: {
            profit_confirmed: true,
            $or: [
              { profit_confirmed_at: { $gte: startDate, $lte: endDate } },
              { profit_confirmed_at: { $exists: false }, created_at: { $gte: startDate, $lte: endDate } },
            ],
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: { $ifNull: ['$profit_confirmed_at', '$created_at'] },
              },
            },
            total_profit: { $sum: { $ifNull: ['$profit_confirmed_amount', 0] } },
          },
        },
        { $sort: { _id: 1 as const } },
      ];

      const [bizResults, billResults] = await Promise.all([
        AiRepository.aggregateBusinessData<{ _id: string; total_profit: number }>(scope, bizPipeline),
        AiRepository.aggregateBills<{ _id: string; total_profit: number }>(scope, billPipeline),
      ]);

      const merged = new Map<string, number>();
      for (const r of [...bizResults, ...billResults]) {
        if (!r._id) continue;
        merged.set(r._id, (merged.get(r._id) ?? 0) + (Number(r.total_profit) || 0));
      }

      return Array.from(merged.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, profit]) => ({
          date,
          profit: Math.round(profit * 100) / 100,
        }));
    }

    if (insightType === 'worker_performance') {
      const workers = await AiRepository.findActiveWorkers(scope);
      if (workers.length === 0) return [];

      const workerIds = workers.map((w) => w._id as ObjectId);
      const [allPayments, allMaterials] = await Promise.all([
        AiRepository.findBatchWorkerPayRecords(scope, workerIds),
        AiRepository.findBatchWorkerMaterials(scope, workerIds),
      ]);

      interface PayItem {
        worker?: { toString(): string } | null;
        units_produced?: number;
        rate_per_unit?: number;
        source_assignment_id?: string | null;
      }
      interface MatItem {
        worker?: { toString(): string } | null;
        status?: string;
        quantity?: number;
        produced_quantity?: number;
        delivered_quantity?: number;
        price_per_unit?: number;
      }

      const typedPayments = allPayments as unknown as PayItem[];
      const typedMaterials = allMaterials as unknown as MatItem[];

      const paymentsByWorker = new Map<string, PayItem[]>();
      for (const p of typedPayments) {
        const wid = p.worker?.toString();
        if (wid) {
          const list = paymentsByWorker.get(wid) ?? [];
          list.push(p);
          paymentsByWorker.set(wid, list);
        }
      }

      const materialsByWorker = new Map<string, MatItem[]>();
      for (const m of typedMaterials) {
        const wid = m.worker?.toString();
        if (wid) {
          const list = materialsByWorker.get(wid) ?? [];
          list.push(m);
          materialsByWorker.set(wid, list);
        }
      }

      const performanceData = [];
      for (const worker of workers) {
        const widStr = (worker._id as ObjectId).toString();
        const payments = paymentsByWorker.get(widStr) ?? [];
        const materials = (materialsByWorker.get(widStr) ?? []).filter((m) => m.status !== 'cancelled');

        const assignmentProducedUnits = materials.reduce(
          (sum, m) => sum + (Number(m.produced_quantity ?? m.delivered_quantity) || 0),
          0
        );
        const hasLinkedAssignmentPay = payments.some((p) => Boolean(p.source_assignment_id));
        const standalonePaymentUnits = payments
          .filter((p) => !p.source_assignment_id)
          .reduce((sum, p) => sum + (Number(p.units_produced) || 0), 0);

        const totalUnits =
          assignmentProducedUnits > 0 || hasLinkedAssignmentPay
            ? assignmentProducedUnits + standalonePaymentUnits
            : payments.reduce((sum, p) => sum + (Number(p.units_produced) || 0), 0);

        const avgPayRate =
          payments.length > 0
            ? payments.reduce((sum, p) => sum + (Number(p.rate_per_unit) || 0), 0) / payments.length
            : 0;

        const materialCost = materials.reduce(
          (sum, m) => sum + (Number(m.quantity) || 0) * (Number(m.price_per_unit) || 0),
          0
        );
        const revenueGenerated = payments.reduce(
          (sum, p) => sum + (Number(p.units_produced) || 0) * (Number(p.rate_per_unit) || 0),
          0
        );

        const efficiency = materialCost > 0 ? (revenueGenerated / materialCost) * 100 : 0;

        performanceData.push({
          name: (worker.name as string | undefined) ?? 'Unknown',
          total_units: totalUnits,
          avg_pay_rate: Math.round(avgPayRate * 100) / 100,
          efficiency: Math.round(efficiency * 100) / 100,
        });
      }

      return performanceData;
    }

    return [];
  }

  static async processAiCommand(scope: TenantScope, userEmail: string, command: string, assistantType = 'jarvis') {
    const cmd = (command || '').toLowerCase();
    const response: Record<string, unknown> = {
      assistant: assistantType,
      timestamp: formatDjangoIso(new Date()),
    };

    try {
      if (cmd.includes('export')) {
        let exportType: string | null = null;
        if (['business', 'sales', 'revenue'].some((kw) => cmd.includes(kw))) {
          exportType = 'business_trends';
        } else if (['worker', 'labor', 'staff'].some((kw) => cmd.includes(kw))) {
          exportType = 'worker_management';
        } else if (['salary', 'payment', 'payroll'].some((kw) => cmd.includes(kw))) {
          exportType = 'salary_payments';
        } else if (['complete', 'all', 'full'].some((kw) => cmd.includes(kw))) {
          exportType = 'complete_analytics';
        }

        if (exportType) {
          const fileUrl = await DashboardService.generateExportFile(scope, exportType);
          response.action = 'download';
          response.file_url = fileUrl;
          response.message = `Your ${exportType.replace('_', ' ')} export is ready!`;
        } else {
          response.action = 'message';
          response.content =
            'Please specify what to export: business trends, worker management, salary payments, or complete analytics';
        }
      } else if (['dashboard', 'home', 'overview'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/dashboard';
      } else if (['insight', 'analysis', 'findings'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/insights';
      } else if (['upload', 'import', 'data'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/upload';
      } else if (['workers', 'staff'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/workers';
      } else if (['bills', 'invoice'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/bills/pakka';
      } else if (['inventory', 'stock'].some((kw) => cmd.includes(kw))) {
        response.action = 'navigate';
        response.url = '/inventory/finished';
      } else if (['show', 'display', 'what is', 'how much'].some((kw) => cmd.includes(kw))) {
        if (['revenue', 'income', 'sales'].some((kw) => cmd.includes(kw))) {
          const data = await this.getInsightData(scope, 'revenue_trends');
          response.action = 'display';
          response.content = JSON.stringify({ type: 'revenue_trends', data });
        } else if (['profit', 'earnings', 'margin'].some((kw) => cmd.includes(kw))) {
          const data = await this.getInsightData(scope, 'profit_analysis');
          response.action = 'display';
          response.content = JSON.stringify({ type: 'profit_analysis', data });
        } else if (['worker', 'staff', 'labor', 'productivity'].some((kw) => cmd.includes(kw))) {
          const data = await this.getInsightData(scope, 'worker_performance');
          response.action = 'display';
          response.content = JSON.stringify({ type: 'worker_performance', data });
        } else {
          response.action = 'message';
          response.content = 'I can show you revenue trends, profit analysis, or worker performance';
        }
      } else {
        response.action = 'message';
        response.content =
          "I can help with exports, navigation, or data analysis. Try: 'Export business trends' or 'Show me worker productivity'";
      }
    } catch (err: unknown) {
      logger.error({ err, companyId: scope.companyId, userEmail, command }, 'Error processing AI command');
      response.action = 'error';
      response.content = 'Error processing your request: An unexpected error occurred while processing your request.';
    }

    return response;
  }
}
