import { ObjectId, type Document, type Filter } from 'mongodb';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgDashboardRepository } from '../../db/pg/dashboardAndAi.pg.js';
import type { TenantScope } from '../../types/tenant.js';

class MongoDashboardRepository {
  static async findBills(scope: TenantScope, filter: Filter<Document> = {}, projection: Document = {}): Promise<Document[]> {
    const col = getCollection('bills');
    return col.find({ ...filter, company_id: scope.companyId }, { projection }).toArray();
  }

  static async findLinkedAssignmentIds(scope: TenantScope): Promise<string[]> {
    const col = getCollection('bills');
    const docs = await col
      .find(
        { company_id: scope.companyId, worker_assignment_ids: { $exists: true, $ne: [] } },
        { projection: { worker_assignment_ids: 1 } }
      )
      .toArray();
    const ids = new Set<string>();
    for (const b of docs) {
      const arr = (b as { worker_assignment_ids?: unknown[] }).worker_assignment_ids;
      if (!Array.isArray(arr)) continue;
      for (const aid of arr) {
        if (typeof aid === 'string' && aid) ids.add(aid);
      }
    }
    return Array.from(ids);
  }

  static async aggregateBills(scope: TenantScope, pipeline: Document[]): Promise<Document[]> {
    const col = getCollection('bills');
    return col.aggregate([{ $match: { company_id: scope.companyId } }, ...pipeline]).toArray();
  }

  static async countBills(scope: TenantScope, filter: Filter<Document> = {}): Promise<number> {
    const col = getCollection('bills');
    return col.countDocuments({ ...filter, company_id: scope.companyId });
  }

  static async countWorkers(scope: TenantScope, filter: Filter<Document> = {}): Promise<number> {
    const col = getCollection('workers');
    return col.countDocuments({ ...filter, company_id: scope.companyId });
  }

  static async findWorkersByIds(scope: TenantScope, ids: (ObjectId | string)[]): Promise<{ _id: ObjectId; name?: string }[]> {
    const col = getCollection<{ _id: ObjectId; name?: string; company_id: string }>('workers');
    const objIds = ids.map((id) => (typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id));
    return col.find({ company_id: scope.companyId, _id: { $in: objIds as ObjectId[] } } as Filter<{ _id: ObjectId; name?: string; company_id: string }>).toArray();
  }

  static async aggregatePayRecords<T extends Document = Document>(scope: TenantScope, pipeline: Document[]): Promise<T[]> {
    const col = getCollection('pay_records');
    return col.aggregate<T>([{ $match: { company_id: scope.companyId } }, ...pipeline]).toArray();
  }

  static async findRecentPayRecords(scope: TenantScope, limit = 10): Promise<Document[]> {
    const col = getCollection('pay_records');
    return col.find({ company_id: scope.companyId }).sort({ date: -1 }).limit(limit).toArray();
  }

  static async findAllWorkers(scope: TenantScope): Promise<Document[]> {
    const col = getCollection('workers');
    return col.find({ company_id: scope.companyId }).toArray();
  }

  static async findAssignmentsForWorker(scope: TenantScope, workerId: ObjectId): Promise<Document[]> {
    const col = getCollection('material_assignments');
    return col.find({ company_id: scope.companyId, worker: workerId }).toArray();
  }

  static async findAllAssignments(scope: TenantScope): Promise<Document[]> {
    const col = getCollection('material_assignments');
    return col.find({ company_id: scope.companyId }).toArray();
  }

  static async findPayRecordsForWorker(scope: TenantScope, workerId: ObjectId): Promise<Document[]> {
    const col = getCollection('pay_records');
    return col.find({ company_id: scope.companyId, worker: workerId }).toArray();
  }

  static async findAllPayRecords(scope: TenantScope): Promise<Document[]> {
    const col = getCollection('pay_records');
    return col.find({ company_id: scope.companyId }).sort({ date: -1 }).toArray();
  }
}

export const DashboardRepository = createModuleRepoProxy(
  'dashboard',
  MongoDashboardRepository,
  PgDashboardRepository
);
