import { ObjectId } from 'mongodb';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgEntityResolverRepository } from '../../db/pg/notebookAndWhatsapp.pg.js';
import type { TenantScope } from '../../types/tenant.js';
import type { BillDoc } from '../bills/bills.repository.js';
import type { InventoryItemDoc } from '../inventory/inventory.repository.js';
import type { PayRecordDoc, WorkerDoc } from '../workers/workers.repository.js';

class MongoEntityResolverRepository {
  static async findMatchingBills(scope: TenantScope, orFilters: Record<string, unknown>[]): Promise<BillDoc[]> {
    return getCollection<BillDoc>('bills')
      .find({ company_id: scope.companyId, $or: orFilters })
      .sort({ created_at: -1 })
      .limit(25)
      .toArray();
  }

  static async findMatchingProducts(scope: TenantScope, namePattern: RegExp): Promise<InventoryItemDoc[]> {
    return getCollection<InventoryItemDoc>('inventory_items')
      .find({ company_id: scope.companyId, name: { $regex: namePattern } })
      .limit(5)
      .toArray();
  }

  static async findMatchingWorkers(scope: TenantScope, namePattern: RegExp): Promise<WorkerDoc[]> {
    return getCollection<WorkerDoc>('workers')
      .find({ company_id: scope.companyId, name: { $regex: namePattern } })
      .limit(5)
      .toArray();
  }

  static async findOpenPayRecordsByWorker(scope: TenantScope, workerId: ObjectId): Promise<PayRecordDoc[]> {
    return getCollection<PayRecordDoc>('pay_records')
      .find({
        company_id: scope.companyId,
        $or: [{ worker_id: workerId.toString() }, { worker: workerId }],
        paid: false,
      })
      .sort({ date: 1, created_at: 1 })
      .limit(10)
      .toArray();
  }
}

export const EntityResolverRepository = createModuleRepoProxy(
  'approvals',
  MongoEntityResolverRepository,
  PgEntityResolverRepository
);
