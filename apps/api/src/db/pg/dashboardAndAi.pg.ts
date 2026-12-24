import { and, eq, gte, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { Document, ObjectId } from 'mongodb';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { fromNumeric } from '../../utils/decimal.js';
import { resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import { billCosts, billPayments, bills, inventoryItems, materialAssignments, payRecords, workers } from '../schema/index.js';
import { idToString, resolveExternalIdMap, toIdLike } from './compat.js';
import { PgBillsRepository } from './bills.pg.js';
import { PgWorkersRepository } from './workers.pg.js';

export class PgDashboardRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async findBills(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<Document[]> {
    return PgBillsRepository.findBills(scope, filter);
  }

  static async findLinkedAssignmentIds(scope: TenantScope): Promise<string[]> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({ workerAssignmentIds: bills.workerAssignmentIds })
        .from(bills)
        .where(eq(bills.companyId, companyUuid))
    );
    const ids = new Set<string>();
    for (const row of rows) {
      if (Array.isArray(row.workerAssignmentIds)) {
        for (const aid of row.workerAssignmentIds) {
          if (aid) ids.add(String(aid));
        }
      }
    }
    return Array.from(ids);
  }

  static async countBills(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<number> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses = [eq(bills.companyId, companyUuid)];
      if (typeof filter.profit_confirmed === 'boolean') {
        clauses.push(eq(bills.profitConfirmed, filter.profit_confirmed));
      }
      const [row] = await tx.select({ count: sql<number>`COUNT(*)::int` }).from(bills).where(and(...clauses));
      return Number(row?.count ?? 0);
    });
  }

  static async countWorkers(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<number> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses = [eq(workers.companyId, companyUuid)];
      if (typeof filter.is_active === 'boolean') {
        clauses.push(eq(workers.isActive, filter.is_active));
      }
      if (filter.created_at && typeof filter.created_at === 'object' && '$lt' in filter.created_at) {
        const dt = (filter.created_at as { $lt: Date }).$lt;
        clauses.push(lt(workers.createdAt, dt));
      }
      const [row] = await tx.select({ count: sql<number>`COUNT(*)::int` }).from(workers).where(and(...clauses));
      return Number(row?.count ?? 0);
    });
  }

  static async findWorkersByIds(scope: TenantScope, ids: (ObjectId | string)[]): Promise<{ _id: ObjectId; name?: string }[]> {
    if (ids.length === 0) return [];
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(ids.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({ id: workers.id, legacyMongoId: workers.legacyMongoId, name: workers.name })
        .from(workers)
        .where(and(eq(workers.companyId, companyUuid), inArray(workers.id, resolved)))
    );
    return rows.map((r) => ({ _id: toIdLike(r.id, r.legacyMongoId), name: r.name }));
  }

  static async findRecentPayRecords(scope: TenantScope, limit = 10): Promise<Document[]> {
    const payments = await PgWorkersRepository.findPayments(scope);
    return payments.slice(0, limit);
  }

  static async findAllWorkers(scope: TenantScope): Promise<Document[]> {
    return PgWorkersRepository.findWorkers(scope);
  }

  static async findAssignmentsForWorker(scope: TenantScope, workerId: ObjectId | string): Promise<Document[]> {
    return PgWorkersRepository.findAssignmentsByWorker(scope, idToString(workerId));
  }

  static async findAllAssignments(scope: TenantScope): Promise<Document[]> {
    return PgWorkersRepository.findAssignments(scope);
  }

  static async findPayRecordsForWorker(scope: TenantScope, workerId: ObjectId | string): Promise<Document[]> {
    return PgWorkersRepository.findPaymentsByWorker(scope, idToString(workerId));
  }

  static async findAllPayRecords(scope: TenantScope): Promise<Document[]> {
    return PgWorkersRepository.findPayments(scope);
  }

  /**
   * Native PostgreSQL 17 SQL implementation of Dashboard summary/overview/trend metrics.
   */
  static async getRevenueProfitTotalsSql(
    scope: TenantScope,
    startDt?: Date,
    endDt?: Date
  ): Promise<{ revenue: number; profit: number }> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const billClauses = [eq(bills.companyId, companyUuid), eq(bills.profitConfirmed, true)];
      if (startDt) billClauses.push(sql`COALESCE(${bills.profitConfirmedAt}, ${bills.createdAt}) >= ${startDt.toISOString()}::timestamptz`);
      if (endDt) billClauses.push(sql`COALESCE(${bills.profitConfirmedAt}, ${bills.createdAt}) < ${endDt.toISOString()}::timestamptz`);

      const matchedBills = await tx.select({ id: bills.id, profitConfirmedAmount: bills.profitConfirmedAmount }).from(bills).where(and(...billClauses));
      if (matchedBills.length === 0) return { revenue: 0, profit: 0 };
      const billIds = matchedBills.map((b) => b.id);

      const [paySum] = await tx
        .select({ total: sql<number>`COALESCE(SUM(${billPayments.amount}), 0)::float8` })
        .from(billPayments)
        .where(and(eq(billPayments.companyId, companyUuid), inArray(billPayments.billId, billIds)));

      const profitSum = matchedBills.reduce((acc, b) => acc + fromNumeric(b.profitConfirmedAmount), 0);
      return {
        revenue: Math.round((Number(paySum?.total) || 0) * 100) / 100,
        profit: Math.round(profitSum * 100) / 100,
      };
    });
  }

  static async getWorkerPaymentsPaidSql(
    scope: TenantScope,
    startDt?: Date,
    endDt?: Date,
    unlinkedOnly = false
  ): Promise<number> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const linkedAssignmentIds = unlinkedOnly ? await this.findLinkedAssignmentIds(scope) : [];
    const linkedAssignUuids = (
      await Promise.all(linkedAssignmentIds.map((id) => resolveMigratedEntityUuid('material_assignments', id)))
    ).filter((v): v is string => Boolean(v));

    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses = [eq(payRecords.companyId, companyUuid)];
      if (startDt) clauses.push(gte(payRecords.recordDate, startDt));
      if (endDt) clauses.push(lt(payRecords.recordDate, endDt));
      if (unlinkedOnly) {
        clauses.push(isNull(payRecords.billId));
        if (linkedAssignUuids.length > 0) {
          clauses.push(
            or(isNull(payRecords.sourceAssignmentId), notInArray(payRecords.sourceAssignmentId, linkedAssignUuids))!
          );
        }
      }

      const [row] = await tx
        .select({ total: sql<number>`COALESCE(SUM(${payRecords.amountPaid}), 0)::float8` })
        .from(payRecords)
        .where(and(...clauses));
      return Math.round((Number(row?.total) || 0) * 100) / 100;
    });
  }

  static async getMonthlyRevExpSql(scope: TenantScope, monthsLimit = 12): Promise<{ year: number; month: number; revenue: number; profit: number }[]> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx.execute<{ year: number; month: number; revenue: number; profit: number }>(sql`
        WITH confirmed AS (
          SELECT b.id,
                 EXTRACT(YEAR FROM COALESCE(b.profit_confirmed_at, b.created_at))::int AS yr,
                 EXTRACT(MONTH FROM COALESCE(b.profit_confirmed_at, b.created_at))::int AS mo,
                 COALESCE(b.profit_confirmed_amount, 0)::float8 AS profit
          FROM bills b
          WHERE b.company_id = ${companyUuid}::uuid AND b.profit_confirmed = true
        ),
        pay_by_bill AS (
          SELECT bill_id, COALESCE(SUM(amount), 0)::float8 AS paid
          FROM bill_payments
          WHERE company_id = ${companyUuid}::uuid
          GROUP BY bill_id
        )
        SELECT c.yr AS year, c.mo AS month,
               COALESCE(SUM(COALESCE(p.paid, 0)), 0)::float8 AS revenue,
               COALESCE(SUM(c.profit), 0)::float8 AS profit
        FROM confirmed c
        LEFT JOIN pay_by_bill p ON p.bill_id = c.id
        GROUP BY c.yr, c.mo
        ORDER BY c.yr DESC, c.mo DESC
        LIMIT ${monthsLimit}
      `);
      return Array.from(rows);
    });
  }

  static async getTopWorkersSql(scope: TenantScope, limit = 5) {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx.execute<{
        name: string;
        total_payout: number;
        payment_count: number;
        latest_payment: Date | null;
      }>(sql`
        SELECT COALESCE(w.name, 'Unknown Worker') AS name,
               COALESCE(SUM(pr.amount_paid), 0)::float8 AS total_payout,
               COUNT(*)::int AS payment_count,
               MAX(pr.record_date) AS latest_payment
        FROM pay_records pr
        LEFT JOIN workers w ON w.id = pr.worker_id
        WHERE pr.company_id = ${companyUuid}::uuid AND pr.amount_paid > 0
        GROUP BY COALESCE(w.name, 'Unknown Worker')
        ORDER BY total_payout DESC
        LIMIT ${limit}
      `);
      return Array.from(rows);
    });
  }

  static async getBillCostsSummarySql(scope: TenantScope) {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const [row] = await tx
        .select({ total: sql<number>`COALESCE(SUM(${billCosts.amount}), 0)::float8` })
        .from(billCosts)
        .where(eq(billCosts.companyId, companyUuid));
      return Number(row?.total ?? 0);
    });
  }

  /**
   * Executes DashboardService aggregation queries natively on PostgreSQL 17 SQL tables.
   */
  static async aggregateBills(scope: TenantScope, pipeline: Document[]): Promise<Document[]> {
    const json = JSON.stringify(pipeline);

    // 1. Combined summary $facet or bill-counts (currentCount / prevCount)
    if (json.includes('currentCount') && json.includes('prevCount')) {
      const matchStage = pipeline.find((s) => '$match' in s) as
        | { $match?: { created_at?: { $gte?: Date } } }
        | undefined;
      const groupStage = pipeline.find((s) => '$group' in s) as
        | {
            $group?: {
              currentCount?: { $sum?: { $cond?: { $gte?: [string, Date] }[] } };
            };
          }
        | undefined;
      const prevStart = matchStage?.$match?.created_at?.$gte;
      const condArr = groupStage?.$group?.currentCount?.$sum?.$cond;
      const curStart = condArr?.[0]?.$gte?.[1];
      const prevIso = prevStart ? new Date(prevStart).toISOString() : null;
      const curIso = (curStart ? new Date(curStart) : new Date(0)).toISOString();
      const { companyUuid } = await this.requireCompanyUuid(scope);
      return withTenantPgSession(companyUuid, async (tx) => {
        const rows = await tx.execute<{ currentCount: number; prevCount: number }>(sql`
          SELECT
            COUNT(*) FILTER (WHERE created_at >= ${curIso}::timestamptz)::int AS "currentCount",
            COUNT(*) FILTER (WHERE created_at < ${curIso}::timestamptz)::int AS "prevCount"
          FROM bills
          WHERE company_id = ${companyUuid}::uuid
            ${prevIso ? sql`AND created_at >= ${prevIso}::timestamptz` : sql``}
        `);
        return Array.from(rows);
      });
    }

    // 2. Profit trends ($week / $dayOfMonth / $month with total_profit)
    if (json.includes('total_profit')) {
      const matchStage = pipeline.find((s) => '$match' in s) as
        | { $match?: { profit_confirmed_at?: { $gte?: Date; $lte?: Date } } }
        | undefined;
      const startDt = matchStage?.$match?.profit_confirmed_at?.$gte;
      const endDt = matchStage?.$match?.profit_confirmed_at?.$lte;
      const { companyUuid } = await this.requireCompanyUuid(scope);

      return withTenantPgSession(companyUuid, async (tx) => {
        const matched = await tx
          .select({ dt: sql<Date>`COALESCE(${bills.profitConfirmedAt}, ${bills.createdAt})`, profit: bills.profitConfirmedAmount })
          .from(bills)
          .where(
            and(
              eq(bills.companyId, companyUuid),
              eq(bills.profitConfirmed, true),
              ...(startDt ? [sql`COALESCE(${bills.profitConfirmedAt}, ${bills.createdAt}) >= ${new Date(startDt).toISOString()}::timestamptz`] : []),
              ...(endDt ? [sql`COALESCE(${bills.profitConfirmedAt}, ${bills.createdAt}) <= ${new Date(endDt).toISOString()}::timestamptz`] : [])
            )
          );

        const buckets = new Map<string, { idObj: Record<string, number>; total: number }>();
        const isDaily = json.includes('$dayOfMonth');
        const isWeekly = json.includes('$week');

        for (const r of matched) {
          const d = r.dt instanceof Date ? r.dt : new Date(r.dt);
          const yr = d.getUTCFullYear();
          const mo = d.getUTCMonth() + 1;
          const day = d.getUTCDate();
          const startOfYear = new Date(Date.UTC(yr, 0, 1));
          const wk = Math.ceil(((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getUTCDay() + 1) / 7);

          const key = isDaily ? `${yr}-${mo}-${day}` : isWeekly ? `${yr}-w${wk}` : `${yr}-${mo}`;
          const idObj: Record<string, number> = isDaily
            ? { year: yr, month: mo, day }
            : isWeekly
              ? { year: yr, week: wk }
              : { year: yr, month: mo };
          const cur = buckets.get(key) ?? { idObj, total: 0 };
          cur.total += fromNumeric(r.profit);
          buckets.set(key, cur);
        }

        return Array.from(buckets.values())
          .sort((a, b) => {
            if (a.idObj.year !== b.idObj.year) return a.idObj.year - b.idObj.year;
            if ((a.idObj.month ?? 0) !== (b.idObj.month ?? 0)) return (a.idObj.month ?? 0) - (b.idObj.month ?? 0);
            if ((a.idObj.week ?? 0) !== (b.idObj.week ?? 0)) return (a.idObj.week ?? 0) - (b.idObj.week ?? 0);
            return (a.idObj.day ?? 0) - (b.idObj.day ?? 0);
          })
          .map((b) => ({ _id: b.idObj, total_profit: b.total }));
      });
    }

    // 3. Monthly Rev/Exp series ($year + $month + $grand_total)
    if (json.includes('$year') && json.includes('$month') && json.includes('revenue')) {
      const series = await this.getMonthlyRevExpSql(scope, 24);
      return series.map((s) => ({ _id: { year: s.year, month: s.month }, revenue: s.revenue, profit: s.profit }));
    }

    // 4. Combined summary $facet on bills or single $match + $group revenue/profit
    const matchStage = pipeline.find((s) => '$match' in s) as
      | { $match?: { profit_confirmed_at?: { $gte?: Date; $lte?: Date } } }
      | undefined;
    const startDt = matchStage?.$match?.profit_confirmed_at?.$gte;
    const endDt = matchStage?.$match?.profit_confirmed_at?.$lte;

    if ((json.includes('prevRevenue') || json.includes('all')) && !startDt) {
      // Combined summary facet from getCombinedSummaryAggregates
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const prevStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const [allTot, prevTot, monthlySeries] = await Promise.all([
        this.getRevenueProfitTotalsSql(scope),
        this.getRevenueProfitTotalsSql(scope, prevStart, monthStart),
        this.getMonthlyRevExpSql(scope, 12),
      ]);
      return [
        {
          revenue: allTot.revenue,
          profit: allTot.profit,
          prevRevenue: prevTot.revenue,
          prevProfit: prevTot.profit,
          monthlySeries: monthlySeries.map((m) => ({ _id: { year: m.year, month: m.month }, revenue: m.revenue, profit: m.profit })),
        },
      ];
    }

    const totals = await this.getRevenueProfitTotalsSql(scope, startDt, endDt);
    return [{ _id: null, revenue: totals.revenue, profit: totals.profit }];
  }

  static async aggregatePayRecords<T extends Document = Document>(scope: TenantScope, pipeline: Document[]): Promise<T[]> {
    const json = JSON.stringify(pipeline);

    if (json.includes('total_payout')) {
      const top = await this.getTopWorkersSql(scope, 5);
      return top as unknown as T[];
    }

    if (json.includes('allPaid') && json.includes('unlinked')) {
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const prevStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const [allPaid, unlinkedTotal, unlinkedPrev] = await Promise.all([
        this.getWorkerPaymentsPaidSql(scope, undefined, undefined, false),
        this.getWorkerPaymentsPaidSql(scope, undefined, undefined, true),
        this.getWorkerPaymentsPaidSql(scope, prevStart, monthStart, true),
      ]);
      return [
        {
          allPaid: [{ total: allPaid }],
          unlinked: [{ total: unlinkedTotal, prev: unlinkedPrev }],
        },
      ] as unknown as T[];
    }

    const matchStage = pipeline.find((s) => '$match' in s) as
      | { $match?: { date?: { $gte?: Date; $lte?: Date }; $or?: unknown[] } }
      | undefined;
    const startDt = matchStage?.$match?.date?.$gte;
    const endDt = matchStage?.$match?.date?.$lte;
    const unlinkedOnly = Boolean(matchStage?.$match?.$or);
    const total = await this.getWorkerPaymentsPaidSql(scope, startDt, endDt, unlinkedOnly);
    return [{ _id: null, total_paid: total }] as unknown as T[];
  }
}

export class PgAiRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async countInventory(scope: TenantScope): Promise<number> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx.select({ count: sql<number>`COUNT(*)::int` }).from(inventoryItems).where(eq(inventoryItems.companyId, companyUuid))
    );
    return Number(row?.count ?? 0);
  }

  static async countWorkers(scope: TenantScope): Promise<number> {
    return PgDashboardRepository.countWorkers(scope);
  }

  static async countBills(scope: TenantScope): Promise<number> {
    return PgDashboardRepository.countBills(scope);
  }

  static async findActiveWorkers(scope: TenantScope): Promise<Document[]> {
    return PgWorkersRepository.findWorkers(scope, { is_active: true });
  }

  static async findWorkerPayRecords(scope: TenantScope, workerId: ObjectId | string): Promise<Document[]> {
    return PgWorkersRepository.findPaymentsByWorker(scope, idToString(workerId));
  }

  static async findWorkerMaterials(scope: TenantScope, workerId: ObjectId | string): Promise<Document[]> {
    return PgWorkersRepository.findAssignmentsByWorker(scope, idToString(workerId));
  }

  static async findBatchWorkerPayRecords(scope: TenantScope, workerIds: (ObjectId | string)[]): Promise<Document[]> {
    if (workerIds.length === 0) return [];
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(workerIds.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const { rows, extMaps } = await withTenantPgSession(companyUuid, async (tx) => {
      const found = await tx
        .select()
        .from(payRecords)
        .where(and(eq(payRecords.companyId, companyUuid), inArray(payRecords.workerId, resolved)));
      const [workerMap, assignMap] = await Promise.all([
        resolveExternalIdMap(tx, workers, companyUuid, found.map((r) => r.workerId)),
        resolveExternalIdMap(tx, materialAssignments, companyUuid, found.map((r) => r.sourceAssignmentId)),
      ]);
      return { rows: found, extMaps: { workerMap, assignMap } };
    });
    return rows.map((r) => {
      const extWorkerId = extMaps.workerMap.get(r.workerId) ?? r.workerId;
      return {
        _id: toIdLike(r.id, r.legacyMongoId),
        company_id: legacyCompanyId,
        worker: toIdLike(r.workerId, extWorkerId !== r.workerId ? extWorkerId : null),
        worker_id: extWorkerId,
        units_produced: fromNumeric(r.unitsProduced),
        rate_per_unit: fromNumeric(r.ratePerUnit),
        amount_paid: fromNumeric(r.amountPaid),
        paid: r.paid,
        source_assignment_id: r.sourceAssignmentId ? (extMaps.assignMap.get(r.sourceAssignmentId) ?? r.sourceAssignmentId) : null,
      };
    });
  }

  static async findBatchWorkerMaterials(scope: TenantScope, workerIds: (ObjectId | string)[]): Promise<Document[]> {
    if (workerIds.length === 0) return [];
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(workerIds.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(and(eq(materialAssignments.companyId, companyUuid), inArray(materialAssignments.workerId, resolved)))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      company_id: legacyCompanyId,
      worker: toIdLike(r.workerId),
      worker_id: r.workerId,
      quantity: fromNumeric(r.quantity),
      produced_quantity: fromNumeric(r.producedQuantity),
      status: r.status,
    }));
  }

  static async getDailyRevenueTrendSql(scope: TenantScope, startDate?: Date, endDate?: Date) {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx.execute<{ _id: string; total_revenue: number }>(sql`
        SELECT TO_CHAR(COALESCE(b.bill_date, b.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS _id,
               COALESCE(SUM(COALESCE(p.paid_amt, 0)), 0)::float8 AS total_revenue
        FROM bills b
        LEFT JOIN (
          SELECT bill_id, SUM(amount)::float8 AS paid_amt
          FROM bill_payments
          WHERE company_id = ${companyUuid}::uuid
          GROUP BY bill_id
        ) p ON p.bill_id = b.id
        WHERE b.company_id = ${companyUuid}::uuid
          ${startDate ? sql`AND COALESCE(b.bill_date, b.created_at) >= ${startDate.toISOString()}::timestamptz` : sql``}
          ${endDate ? sql`AND COALESCE(b.bill_date, b.created_at) < ${endDate.toISOString()}::timestamptz` : sql``}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      return Array.from(rows);
    });
  }

  static async getDailyProfitTrendSql(scope: TenantScope, startDate?: Date, endDate?: Date) {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx.execute<{ _id: string; total_profit: number }>(sql`
        SELECT TO_CHAR(COALESCE(profit_confirmed_at, created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS _id,
               COALESCE(SUM(COALESCE(profit_confirmed_amount, 0)), 0)::float8 AS total_profit
        FROM bills
        WHERE company_id = ${companyUuid}::uuid AND profit_confirmed = true
          ${startDate ? sql`AND COALESCE(profit_confirmed_at, created_at) >= ${startDate.toISOString()}::timestamptz` : sql``}
          ${endDate ? sql`AND COALESCE(profit_confirmed_at, created_at) < ${endDate.toISOString()}::timestamptz` : sql``}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      return Array.from(rows);
    });
  }

  static async aggregateBills<T extends Document = Document>(scope: TenantScope, pipeline: Document[]): Promise<T[]> {
    const json = JSON.stringify(pipeline);
    const matchStage = pipeline.find((s) => '$match' in s) as
      | { $match?: { date?: { $gte?: Date; $lte?: Date }; profit_confirmed_at?: { $gte?: Date; $lte?: Date } } }
      | undefined;
    if (json.includes('total_profit')) {
      const startDt = matchStage?.$match?.profit_confirmed_at?.$gte;
      const endDt = matchStage?.$match?.profit_confirmed_at?.$lte;
      return (await this.getDailyProfitTrendSql(scope, startDt, endDt)) as unknown as T[];
    }
    const startDt = matchStage?.$match?.date?.$gte;
    const endDt = matchStage?.$match?.date?.$lte;
    return (await this.getDailyRevenueTrendSql(scope, startDt, endDt)) as unknown as T[];
  }
}
