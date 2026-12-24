import { ObjectId, type Document } from 'mongodb';
import { isValidEntityId } from '../../db/migration/idMap.js';
import { DashboardRepository } from './dashboard.repository.js';
import { StorageService } from '../storage/storage.service.js';
import { CacheService } from '../../services/cache.service.js';
import { env } from '../../config/env.js';
import {
  calcChange,
  getMonthBoundaries,
  buildZonedDateRange,
  getZonedDateParts,
  formatDjangoIso,
} from '../../utils/timezone.js';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export class DashboardService {
  static async getBillFinancials(scope: TenantScope, startDt?: Date, endDt?: Date) {
    const filter: Record<string, unknown> = {
      profit_confirmed: true,
    };

    if (startDt || endDt) {
      const dateRange: Record<string, unknown> = {};
      if (startDt) dateRange.$gte = startDt;
      if (endDt) dateRange.$lte = endDt;
      filter.profit_confirmed_at = dateRange;
    }

    const pipeline: Document[] = [
      { $match: filter },
      {
        $group: {
          _id: null,
          revenue: {
            $sum: {
              $reduce: {
                input: { $ifNull: ['$payments', []] },
                initialValue: 0,
                in: { $add: ['$$value', { $ifNull: ['$$this.amount', 0] }] },
              },
            },
          },
          profit: { $sum: { $ifNull: ['$profit_confirmed_amount', 0] } },
        },
      },
    ];

    const results = await DashboardRepository.aggregateBills(scope, pipeline);
    const result = results[0] || {};
    const totalRevenue = Number(result.revenue) || 0;
    const totalProfit = Number(result.profit) || 0;

    return {
      revenue: Math.round(totalRevenue * 100) / 100,
      profit: Math.round(totalProfit * 100) / 100,
    };
  }

  static async getWorkerPaymentsPaid(scope: TenantScope, startDt?: Date, endDt?: Date) {
    const match: Record<string, unknown> = {};

    if (startDt || endDt) {
      const dateRange: Record<string, unknown> = {};
      if (startDt) dateRange.$gte = startDt;
      if (endDt) dateRange.$lte = endDt;
      match.date = dateRange;
    }

    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: null,
          total_paid: { $sum: '$amount_paid' },
        },
      },
    ];

    const results = await DashboardRepository.aggregatePayRecords(scope, pipeline);
    const result = results[0] || {};
    return Math.round((Number(result.total_paid) || 0) * 100) / 100;
  }

  static async getUnlinkedWorkerPaymentsPaid(
    scope: TenantScope,
    startDt?: Date,
    endDt?: Date,
    preloadedLinkedAssignmentIds?: string[]
  ) {
    const linkedAssignmentIds = preloadedLinkedAssignmentIds ?? (await DashboardRepository.findLinkedAssignmentIds(scope));

    const match: Record<string, unknown> = {
      $or: [{ bill_id: null }, { bill_id: '' }, { bill_id: { $exists: false } }],
    };
    if (linkedAssignmentIds.length > 0) {
      match.source_assignment_id = { $nin: linkedAssignmentIds };
    }

    if (startDt || endDt) {
      const dateRange: Record<string, unknown> = {};
      if (startDt) dateRange.$gte = startDt;
      if (endDt) dateRange.$lte = endDt;
      match.date = dateRange;
    }

    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: null,
          total_paid: { $sum: '$amount_paid' },
        },
      },
    ];

    const results = await DashboardRepository.aggregatePayRecords(scope, pipeline);
    const result = results[0] || {};
    return Math.round((Number(result.total_paid) || 0) * 100) / 100;
  }

  private static async getCombinedSummaryAggregates(
    scope: TenantScope,
    currentMonthStart: Date,
    prevMonthStart: Date,
    prevMonthEnd: Date
  ) {
    const linkedIds = await DashboardRepository.findLinkedAssignmentIds(scope);
    const unlinkedFilter: Record<string, unknown> = {
      $or: [{ bill_id: null }, { bill_id: '' }, { bill_id: { $exists: false } }],
      ...(linkedIds.length > 0 ? { source_assignment_id: { $nin: linkedIds } } : {}),
    };

    const [billFacetRes, payFacetRes, workerFacetRes] = await Promise.all([
      DashboardRepository.aggregateBills(scope, [
        { $match: { profit_confirmed: true } },
        {
          $group: {
            _id: null,
            revenue: {
              $sum: {
                $reduce: {
                  input: { $ifNull: ['$payments', []] },
                  initialValue: 0,
                  in: { $add: ['$$value', { $ifNull: ['$$this.amount', 0] }] },
                },
              },
            },
            profit: { $sum: { $ifNull: ['$profit_confirmed_amount', 0] } },
            prevRevenue: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ['$profit_confirmed_at', prevMonthStart] }, { $lte: ['$profit_confirmed_at', prevMonthEnd] }] },
                  {
                    $reduce: {
                      input: { $ifNull: ['$payments', []] },
                      initialValue: 0,
                      in: { $add: ['$$value', { $ifNull: ['$$this.amount', 0] }] },
                    },
                  },
                  0,
                ],
              },
            },
            prevProfit: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ['$profit_confirmed_at', prevMonthStart] }, { $lte: ['$profit_confirmed_at', prevMonthEnd] }] },
                  { $ifNull: ['$profit_confirmed_amount', 0] },
                  0,
                ],
              },
            },
          },
        },
      ]),
      DashboardRepository.aggregatePayRecords(scope, [
        {
          $facet: {
            allPaid: [{ $group: { _id: null, total: { $sum: '$amount_paid' } } }],
            unlinked: [
              { $match: unlinkedFilter },
              {
                $group: {
                  _id: null,
                  total: { $sum: '$amount_paid' },
                  prev: {
                    $sum: {
                      $cond: [
                        { $and: [{ $gte: ['$date', prevMonthStart] }, { $lte: ['$date', prevMonthEnd] }] },
                        '$amount_paid',
                        0,
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      ]),
      Promise.all([
        DashboardRepository.countWorkers(scope, { is_active: true }),
        DashboardRepository.countWorkers(scope, { is_active: true, created_at: { $lt: currentMonthStart } }),
      ]),
    ]);

    const billRow = (billFacetRes[0] ?? {}) as Record<string, unknown>;
    const payFacet = (payFacetRes[0] ?? {}) as {
      allPaid?: { total?: number }[];
      unlinked?: { total?: number; prev?: number }[];
    };
    const allPaidRow = payFacet.allPaid?.[0] ?? {};
    const unlinkedRow = payFacet.unlinked?.[0] ?? {};

    return {
      billsRevenue: Math.round((Number(billRow.revenue) || 0) * 100) / 100,
      billsProfit: Math.round((Number(billRow.profit) || 0) * 100) / 100,
      prevBillsRevenue: Math.round((Number(billRow.prevRevenue) || 0) * 100) / 100,
      prevBillsProfit: Math.round((Number(billRow.prevProfit) || 0) * 100) / 100,
      workerPaid: Math.round((Number(allPaidRow.total) || 0) * 100) / 100,
      unlinkedWorkerPaid: Math.round((Number(unlinkedRow.total) || 0) * 100) / 100,
      prevUnlinkedWorkerPaid: Math.round((Number(unlinkedRow.prev) || 0) * 100) / 100,
      activeWorkers: workerFacetRes[0],
      prevWorkers: workerFacetRes[1],
    };
  }

  static async getLiveFinancialSummary(scope: TenantScope) {
    const [bills, workerPaid, unlinkedWorkerPaid] = await Promise.all([
      this.getBillFinancials(scope),
      this.getWorkerPaymentsPaid(scope),
      this.getUnlinkedWorkerPaymentsPaid(scope),
    ]);

    const totalRevenue = Math.round(bills.revenue * 100) / 100;
    const totalProfit = Math.round((bills.profit - unlinkedWorkerPaid) * 100) / 100;

    return {
      total_revenue: totalRevenue,
      total_profit: totalProfit,
      worker_payments: workerPaid,
      breakdown: {
        bills: { revenue: bills.revenue, profit: bills.profit },
      },
    };
  }

  static async invalidateCompanyCache(companyId: string): Promise<number> {
    return CacheService.invalidateCompanyNamespace(companyId, 'dashboard');
  }

  static async getSummaryData(scope: TenantScope) {
    const companyId = getScopeCompanyId(scope);
    return CacheService.getOrSet(companyId, 'dashboard', 'summary', env.DASHBOARD_CACHE_TTL_SEC, async () => {
      const { currentMonthStart, prevMonthStart, prevMonthEnd } = getMonthBoundaries(
        new Date(),
        env.APP_TIME_ZONE
      );

      const agg = await this.getCombinedSummaryAggregates(
        scope,
        currentMonthStart,
        prevMonthStart,
        prevMonthEnd
      );

      const liveTotalRevenue = Math.round(agg.billsRevenue * 100) / 100;
      const liveTotalProfit = Math.round((agg.billsProfit - agg.unlinkedWorkerPaid) * 100) / 100;

      const prevRevenue = Math.round(agg.prevBillsRevenue * 100) / 100;
      const prevProfit = Math.round((agg.prevBillsProfit - agg.prevUnlinkedWorkerPaid) * 100) / 100;

      return {
        total_revenue: liveTotalRevenue,
        total_profit: liveTotalProfit,
        worker_payments: agg.workerPaid,
        breakdown: {
          bills: { revenue: agg.billsRevenue, profit: agg.billsProfit },
        },
        active_workers: agg.activeWorkers,
        revenue_change: calcChange(prevRevenue, liveTotalRevenue),
        profit_change: calcChange(prevProfit, liveTotalProfit),
        workers_change: calcChange(agg.prevWorkers, agg.activeWorkers),
      };
    });
  }

  private static buildDateRange(months: number) {
    return buildZonedDateRange(months, new Date(), env.APP_TIME_ZONE);
  }

  private static async getBillMonthlySeries(scope: TenantScope, startDt: Date, endDt: Date) {
    const pipeline = [
      {
        $match: {
          profit_confirmed: true,
          profit_confirmed_at: { $gte: startDt, $lte: endDt },
        },
      },
      {
        $group: {
          _id: {
            year: { $year: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
            month: { $month: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
          },
          revenue: { $sum: '$grand_total' },
          profit: { $sum: '$profit_confirmed_amount' },
        },
      },
    ];

    const results = await DashboardRepository.aggregateBills(scope, pipeline);
    const series: Record<string, { revenue: number; profit: number }> = {};
    for (const r of results) {
      const idObj = r._id as { year: number; month: number };
      const key = `${idObj.year}-${idObj.month}`;
      series[key] = {
        revenue: Number(r.revenue) || 0,
        profit: Number(r.profit) || 0,
      };
    }
    return series;
  }

  static async getRevExpData(
    scope: TenantScope,
    months = 6,
    preloadedBillSeries?: Record<string, { revenue: number; profit: number }>
  ) {
    const { startDt, endDt } = this.buildDateRange(months);
    const billSeries = preloadedBillSeries ?? (await this.getBillMonthlySeries(scope, startDt, endDt));

    const sortedKeys = Object.keys(billSeries).sort((a, b) => {
      const [y1, m1] = a.split('-').map(Number);
      const [y2, m2] = b.split('-').map(Number);
      return y1 !== y2 ? y1 - y2 : m1 - m2;
    });

    const labels: string[] = [];
    const revenue: number[] = [];
    const expenses: number[] = [];

    for (const key of sortedKeys) {
      const [year, month] = key.split('-').map(Number);
      const bill = billSeries[key];
      labels.push(`${MONTH_ABBR[month - 1]} ${year}`);
      revenue.push(Math.round(bill.revenue * 100) / 100);
      expenses.push(Math.round(Math.max(bill.revenue - bill.profit, 0) * 100) / 100);
    }

    return { labels, revenue, expenses };
  }

  static async getProfitTrends(
    scope: TenantScope,
    months = 6,
    interval = 'monthly',
    preloadedBillSeries?: Record<string, { revenue: number; profit: number }>
  ) {
    const { startDt, endDt } = this.buildDateRange(months);

    if (interval === 'monthly') {
      const billSeries = preloadedBillSeries ?? (await this.getBillMonthlySeries(scope, startDt, endDt));
      const sortedKeys = Object.keys(billSeries).sort((a, b) => {
        const [y1, m1] = a.split('-').map(Number);
        const [y2, m2] = b.split('-').map(Number);
        return y1 !== y2 ? y1 - y2 : m1 - m2;
      });

      const labels: string[] = [];
      const profit: number[] = [];

      for (const key of sortedKeys) {
        const [year, month] = key.split('-').map(Number);
        labels.push(`${MONTH_ABBR[month - 1]} ${year}`);
        profit.push(Math.round(billSeries[key].profit * 100) / 100);
      }

      return { labels, profit, interval };
    }

    const groupId =
      interval === 'daily'
        ? {
            year: { $year: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
            month: { $month: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
            day: { $dayOfMonth: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
          }
        : interval === 'weekly'
          ? {
              year: { $year: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
              week: { $week: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
            }
          : {
              year: { $year: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
              month: { $month: { date: '$profit_confirmed_at', timezone: env.APP_TIME_ZONE } },
            };

    const pipeline: Document[] = [
      {
        $match: {
          profit_confirmed: true,
          profit_confirmed_at: { $gte: startDt, $lte: endDt },
        },
      },
      {
        $group: {
          _id: groupId,
          total_profit: { $sum: { $ifNull: ['$profit_confirmed_amount', 0] } },
        },
      },
      {
        $sort: {
          '_id.year': 1 as const,
          '_id.month': 1 as const,
          '_id.week': 1 as const,
          '_id.day': 1 as const,
        },
      },
    ];

    const results = await DashboardRepository.aggregateBills(scope, pipeline);
    const labels: string[] = [];
    const profit: number[] = [];

    for (const r of results) {
      const idObj = r._id as { day?: number; month?: number; week?: number; year?: number };
      if (interval === 'daily') {
        labels.push(`${idObj.day}/${idObj.month}`);
      } else if (interval === 'weekly') {
        labels.push(`Week ${idObj.week}`);
      } else {
        labels.push(`${MONTH_ABBR[(idObj.month ?? 1) - 1]} ${idObj.year}`);
      }
      profit.push(Math.round((Number(r.total_profit) || 0) * 100) / 100);
    }

    return { labels, profit, interval };
  }

  static async getWorkerPayments(scope: TenantScope) {
    const records = await DashboardRepository.findRecentPayRecords(scope, 10);

    const workerIds = [
      ...new Set(
        records
          .map((r) => {
            if (!r.worker) return (r.worker_id as string | undefined) ?? null;
            if (r.worker instanceof ObjectId) return r.worker.toString();
            if (typeof r.worker === 'string') return r.worker;
            if ((r.worker as { _id?: unknown })._id) return String((r.worker as { _id: unknown })._id);
            return (r.worker_id as string | undefined) ?? null;
          })
          .filter(Boolean)
      ),
    ] as string[];

    const validWorkerIds = workerIds
      .filter((id): id is string => typeof id === 'string' && isValidEntityId(id))
      .map((id) => (ObjectId.isValid(id) ? new ObjectId(id) : (id as unknown as ObjectId)));

    const workerDocs = await DashboardRepository.findWorkersByIds(scope, validWorkerIds);
    const workerMap = new Map(workerDocs.map((w) => [w._id.toString(), w]));

    const results = [];
    for (const r of records) {
      let workerId: string | null = null;
      if (r.worker_id) workerId = String(r.worker_id);
      else if (r.worker instanceof ObjectId) workerId = r.worker.toString();
      else if (typeof r.worker === 'string') workerId = r.worker;
      else if ((r.worker as { _id?: unknown })?._id) workerId = String((r.worker as { _id: unknown })._id);
      else if (r.worker && typeof r.worker === 'object' && 'toString' in r.worker) workerId = String(r.worker);

      const worker = workerId ? workerMap.get(workerId) : null;
      const workerName = worker?.name ?? (workerId ? 'Deleted Worker' : 'Unknown');

      const unitsProduced = Number(r.units_produced) || 0;
      const ratePerUnit = Number(r.rate_per_unit) || 0;
      const totalOwed = unitsProduced * ratePerUnit;
      const amountPaid = Number(r.amount_paid) || 0;
      const isPaid = Boolean(r.paid) || amountPaid >= totalOwed;
      const rawDate = r.date instanceof Date ? r.date : r.date ? new Date(r.date as string | Date) : new Date();
      const dateObj = isNaN(rawDate.getTime()) ? new Date() : rawDate;
      const zoned = getZonedDateParts(dateObj, env.APP_TIME_ZONE);
      const monthStr = `${MONTH_NAMES[zoned.month - 1]} ${zoned.year}`;

      results.push({
        name: workerName,
        month: monthStr,
        amount: totalOwed,
        amount_paid: amountPaid,
        balance_due: Math.max(totalOwed - amountPaid, 0),
        status: isPaid ? 'Paid' : amountPaid > 0 ? 'Partial' : 'Pending',
      });
    }

    return results;
  }

  static async getTopWorkers(scope: TenantScope) {
    const pipeline = [
      {
        $group: {
          _id: '$worker',
          total_payout: { $sum: '$amount_paid' },
          payment_count: { $sum: 1 },
          latest_payment: { $max: '$date' },
        },
      },
      { $sort: { total_payout: -1 as const } },
      { $limit: 5 },
      {
        $lookup: {
          from: 'workers',
          localField: '_id',
          foreignField: '_id',
          as: 'worker_info',
        },
      },
      { $unwind: '$worker_info' },
      {
        $project: {
          name: '$worker_info.name',
          total_payout: 1,
          payment_count: 1,
          latest_payment: 1,
        },
      },
    ];

    const results = await DashboardRepository.aggregatePayRecords<{
      name?: string;
      total_payout?: number;
      payment_count?: number;
      latest_payment?: Date | string | null;
    }>(scope, pipeline);
    return results.map((w) => {
      const latest = w.latest_payment;
      const latestStr = latest ? formatDjangoIso(latest) : 'N/A';
      return {
        name: w.name ?? 'Unknown',
        total_payout: Number(w.total_payout) || 0,
        payment_count: Number(w.payment_count) || 0,
        latest_payment: latestStr,
      };
    });
  }

  static async getDashboardData(scope: TenantScope) {
    const companyId = getScopeCompanyId(scope);
    return CacheService.getOrSet(companyId, 'dashboard', 'overview', env.DASHBOARD_CACHE_TTL_SEC, async () => {
      const { startDt, endDt } = this.buildDateRange(6);
      const { currentMonthStart, prevMonthStart, prevMonthEnd } = getMonthBoundaries(
        new Date(),
        env.APP_TIME_ZONE
      );
      const billSeriesPromise = this.getBillMonthlySeries(scope, startDt, endDt);
      const billCountsPromise = DashboardRepository.aggregateBills(scope, [
        { $match: { created_at: { $gte: prevMonthStart } } },
        {
          $group: {
            _id: null,
            currentCount: {
              $sum: { $cond: [{ $gte: ['$created_at', currentMonthStart] }, 1, 0] },
            },
            prevCount: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ['$created_at', prevMonthStart] }, { $lte: ['$created_at', prevMonthEnd] }] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]);

      const [summary, billSeries, workers, topWorkers, billCountsRes] = await Promise.all([
        this.getSummaryData(scope),
        billSeriesPromise,
        this.getWorkerPayments(scope),
        this.getTopWorkers(scope),
        billCountsPromise,
      ]);

      const countRow = (billCountsRes[0] ?? {}) as { currentCount?: number; prevCount?: number };
      const billsCount = Number(countRow.currentCount) || 0;
      const prevMonthBillsCount = Number(countRow.prevCount) || 0;

      const [revExp, profitTrends] = await Promise.all([
        this.getRevExpData(scope, 6, billSeries),
        this.getProfitTrends(scope, 6, 'monthly', billSeries),
      ]);

      const billsChange = prevMonthBillsCount > 0 ? calcChange(prevMonthBillsCount, billsCount) : null;

      return {
        summary,
        revExp,
        profitTrends,
        workers,
        topWorkers,
        billsCount,
        billsChange,
      };
    });
  }

  static async generateExportFile(scope: TenantScope, reportType: string): Promise<string> {
    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const filename = `exports/${scope.companyId}/${reportType}_${timestamp}.csv`;

    const toCsvCell = (val: unknown): string => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const toCsvRow = (arr: unknown[]): string => arr.map(toCsvCell).join(',');
    const formatDate = (val: unknown): string => {
      if (!val) return '';
      if (val instanceof Date) {
        return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
      }
      if (typeof val === 'string' && val.length >= 10) {
        return val.slice(0, 10);
      }
      return String(val);
    };

    const lines: string[] = [];

    if (reportType === 'business_trends') {
      const confirmedBills = await DashboardRepository.findBills(scope, { profit_confirmed: true });
      lines.push(toCsvRow(['Date', 'Product', 'Category', 'Quantity Sold', 'Production Cost', 'Selling Price', 'Revenue', 'Profit']));
      for (const bill of confirmedBills) {
        const bDate = formatDate(bill.profit_confirmed_at ?? bill.created_at);
        const products = Array.isArray(bill.products)
          ? (bill.products as { name?: string; quantity?: number; rate?: number }[])
          : [];
        const totalLineRev = products.reduce(
          (sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.rate) || 0),
          0
        );
        const billProfit = Number(bill.profit_confirmed_amount) || 0;
        for (const p of products) {
          const qty = Number(p.quantity) || 0;
          const sellPrice = Number(p.rate) || 0;
          const rev = qty * sellPrice;
          const share = totalLineRev > 0 ? rev / totalLineRev : 0;
          const profit = Math.round(billProfit * share * 100) / 100;
          const prodCost = qty > 0 ? Math.round(((rev - profit) / qty) * 100) / 100 : 0;
          lines.push(toCsvRow([
            bDate,
            p.name ?? '',
            `Bill (${bill.invoice_number ?? bill.bill_type ?? 'order'})`,
            qty,
            prodCost,
            sellPrice,
            rev,
            profit,
          ]));
        }
      }
    } else if (reportType === 'worker_management') {
      const [workers, allAssignments, allPayRecords] = await Promise.all([
        DashboardRepository.findAllWorkers(scope),
        DashboardRepository.findAllAssignments(scope),
        DashboardRepository.findAllPayRecords(scope),
      ]);

      const assignmentsByWorker = new Map<string, Document[]>();
      for (const a of allAssignments) {
        const wid = a.worker ? String(a.worker) : (a.worker_id ? String(a.worker_id) : null);
        if (wid) {
          if (!assignmentsByWorker.has(wid)) assignmentsByWorker.set(wid, []);
          assignmentsByWorker.get(wid)!.push(a);
        }
      }

      const payRecordsByWorker = new Map<string, Document[]>();
      for (const p of allPayRecords) {
        const wid = p.worker ? String(p.worker) : (p.worker_id ? String(p.worker_id) : null);
        if (wid) {
          if (!payRecordsByWorker.has(wid)) payRecordsByWorker.set(wid, []);
          payRecordsByWorker.get(wid)!.push(p);
        }
      }

      lines.push(toCsvRow(['Worker Name', 'Contact', 'Status', 'Total Materials Assigned', 'Total Value', 'Total Units Produced', 'Total Pay Due']));
      for (const w of workers) {
        const widStr = w._id !== undefined && w._id !== null ? String(w._id) : '';
        const materials = (assignmentsByWorker.get(widStr) ?? []).filter((m) => m.status !== 'cancelled');
        const payRecords = payRecordsByWorker.get(widStr) ?? [];
        const totalMaterials = materials.reduce((sum, m) => sum + (Number(m.quantity) || 0), 0);
        const totalValue = materials.reduce((sum, m) => sum + (Number(m.quantity) || 0) * (Number(m.price_per_unit) || 0), 0);
        const assignmentUnits = materials.reduce(
          (sum, m) => sum + (Number(m.produced_quantity ?? m.delivered_quantity) || 0),
          0
        );
        const hasLinkedAssignmentPay = payRecords.some((p) => Boolean(p.source_assignment_id));
        const standaloneUnits = payRecords
          .filter((p) => !p.source_assignment_id)
          .reduce((sum, p) => sum + (Number(p.units_produced) || 0), 0);
        const totalUnits =
          assignmentUnits > 0 || hasLinkedAssignmentPay
            ? assignmentUnits + standaloneUnits
            : payRecords.reduce((sum, p) => sum + (Number(p.units_produced) || 0), 0);
        const totalPay = payRecords.reduce((sum, p) => sum + (Number(p.units_produced) || 0) * (Number(p.rate_per_unit) || 0), 0);
        lines.push(toCsvRow([
          w.name ?? 'Unknown',
          w.phone ?? '',
          w.is_active ? 'Active' : 'Inactive',
          totalMaterials,
          totalValue,
          totalUnits,
          totalPay,
        ]));
      }
    } else if (reportType === 'salary_payments') {
      const rawPayments = await DashboardRepository.findAllPayRecords(scope);
      interface ExportPayRecord {
        worker?: ObjectId | string | null;
        date?: unknown;
        product_name?: string;
        units_produced?: number;
        rate_per_unit?: number;
        paid?: boolean;
      }
      const payments = rawPayments as unknown as ExportPayRecord[];
      lines.push(toCsvRow(['Date', 'Worker', 'Product', 'Units Produced', 'Rate per Unit', 'Amount Due', 'Payment Status']));
      const workerIds: (string | ObjectId)[] = [];
      for (const p of payments) {
        if (p.worker) {
          workerIds.push(p.worker);
        }
      }
      const workers = await DashboardRepository.findWorkersByIds(scope, workerIds);
      const workerMap = new Map<string, string>(workers.map((w) => [w._id.toString(), w.name ?? 'Unknown']));

      for (const p of payments) {
        const widStr = p.worker ? String(p.worker) : null;
        const wName = widStr ? workerMap.get(widStr) ?? 'Unknown' : 'Unknown';
        const units = Number(p.units_produced) || 0;
        const rate = Number(p.rate_per_unit) || 0;
        lines.push(toCsvRow([
          formatDate(p.date),
          wName,
          p.product_name ?? '',
          units,
          rate,
          units * rate,
          p.paid ? 'Paid' : 'Pending',
        ]));
      }
    } else if (reportType === 'complete_analytics') {
      const liveSummary = await this.getSummaryData(scope);
      lines.push('Financial Summary');
      lines.push(toCsvRow(['Timestamp', 'Total Revenue', 'Total Profit', 'Worker Payments', 'Active Workers']));
      lines.push(toCsvRow([
        formatDate(new Date()),
        liveSummary.total_revenue,
        liveSummary.total_profit,
        liveSummary.worker_payments,
        liveSummary.active_workers,
      ]));
    }

    const csvContent = lines.join('\n') + '\n';
    return StorageService.save(filename, Buffer.from(csvContent, 'utf8'), 'text/csv');
  }
}
